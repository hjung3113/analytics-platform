// #4201: Real-server integration tests for the nine validation-issue writes. Proves exact `200` `outcome: 'not_found'`
// (zero rows/audits/receipts), D1 (`changeState` invalid occurrenceId), phase-specific hidden + authority loss (S1/S2/S4/S5),
// same-key vs new-key replay/delete, and unchanged refusals. Throwaway DB only via PLATFORM_API_ENV_FILE.
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import type { StorageBackend } from '../../../lib/storage/index.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { afterLockWait } from './vf-test-locks.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const tag = `ir4201-${randomUUID().slice(0, 8)}`;
const id = () => randomUUID();
const H = (c: string) => c.repeat(64);
const SAMPLE_SET = JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: H('a') }], sourceOwner: 'synthetic' });

type IssueActionName =
  | 'validationIssueRegister'
  | 'validationIssueComment'
  | 'validationIssueCorrect'
  | 'validationIssueLinkOccurrence'
  | 'validationIssueLinkEvidence'
  | 'roundDiscussionComment'
  | 'validationIssueAttachFiles'
  | 'validationIssueDeleteFile'
  | 'validationIssueChangeState';

interface Person { id: string; cookie: string; csrf: string }
interface Answer {
  outcome: string;
  data: unknown;
  version: string | null;
  fieldErrors: { path: string[]; code: string }[];
  replayed: boolean;
  correlationId: string;
  message?: string;
}
interface MissCase {
  label: string;
  action: IssueActionName;
  actor: () => Person;
  input: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  expectedVersion?: string;
}

const ISSUE_TABLES = [
  'validation_issue_transition',
  'validation_issue_comment_reference',
  'validation_issue_attachment_event',
  'validation_issue_evidence_ref',
  'validation_issue_occurrence',
  'validation_issue_comment',
  'round_comment',
  'validation_issue_event',
  'validation_issue_number',
  'validation_issue',
] as const;

describe.skipIf(!APP_URL || !MIGRATE_URL || !WORKSPACE)('validation issue refusals and boundary translation (#4201)', () => {
  const objects = new Map<string, Buffer>();
  const storage: StorageBackend = {
    async put(input) { objects.set(input.key, Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from([])); return { key: input.key }; },
    async get(key) {
      const bytes = objects.get(key);
      if (!bytes) throw Object.assign(new Error('no such key'), { name: 'NoSuchKey' });
      return { stream: Readable.from(bytes), mimeType: 'text/plain', size: bytes.byteLength };
    },
    async delete(key) { objects.delete(key); },
    async exists(key) { return objects.has(key); },
  };

  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let actor: Person;
  let plainUser: Person;
  let otherWorkspace = '';
  let foreignActor = '';

  let vendorId = '';
  let modelId = '';
  let hiddenModelId = '';
  let restrictedSwId = '';
  let visibleSwId = '';

  let projectId = '';
  let roundId = '';
  let hiddenRoundOnVisibleProjectId = '';
  let otherProjectId = '';
  let otherRoundId = '';
  let hiddenProjectBySwId = '';
  let visibleRoundOnHiddenSwProjectId = '';
  let hiddenModelProjectId = '';
  let hiddenModelRoundId = '';
  let foreignProjectId = '';
  let foreignRoundId = '';

  let issueId = '';
  let hiddenRoundOccurrenceId = '';
  let hiddenIssueId = '';
  let foreignIssueId = '';
  let foreignOccurrenceId = '';
  let attemptId = '';
  let otherAttemptId = '';
  let ruleResultId = '';
  let otherRuleResultId = '';
  let requestId = '';
  let otherRequestId = '';
  let attachedFileId = '';
  let otherIssueAttachedFileId = '';
  let commentId = '';
  let eventId = '';

  const people: string[] = [];
  const workspaces: string[] = [];
  const vendors: string[] = [];
  const models: string[] = [];
  const softwares: string[] = [];
  const projects: string[] = [];
  const issues: string[] = [];
  const attachments: string[] = [];
  const requests: string[] = [];

  const sql = (text: string, values: unknown[] = []) => migrate.pool.query(text, values);
  const cookie = (who: Person) => ({ cookie: `${SESSION_COOKIE_NAME}=${who.cookie}` });
  const headers = (who: Person, write = true) => ({ ...cookie(who), ...(write ? { 'x-csrf-token': who.csrf } : {}) });

  async function person(roleLevel: 'admin' | 'developer' | 'user' = 'developer', workspace = WORKSPACE): Promise<Person> {
    const externalId = `${tag}-${people.length}`;
    const { id: actorId } = await insertActorRow(db, { workspaceId: workspace, externalId, roleLevel });
    people.push(actorId);
    const session = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` } });
    return { id: actorId, cookie: session, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }

  async function grant(who: Person, capability: string) {
    await sql('insert into permission.permission_grants (workspace_id,actor_id,capability,granted_by_actor_id) values ($1,$2,$3,$4)', [WORKSPACE, who.id, capability, admin.id]);
  }

  async function revoke(who: Person, capability: string) {
    await sql('update permission.permission_grants set revoked_at=now(),revoked_by_actor_id=$3 where workspace_id=$1 and actor_id=$2 and capability=$4 and revoked_at is null', [WORKSPACE, who.id, admin.id, capability]);
  }

  async function act(
    action: IssueActionName,
    input: Record<string, unknown>,
    who: Person,
    opts: { key?: string; expectedVersion?: string } = {},
  ) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/menu-action',
      headers: headers(who),
      payload: {
        action: `logLifecycle.${action}`,
        context: {},
        input,
        idempotencyKey: opts.key ?? id(),
        ...(opts.expectedVersion !== undefined ? { expectedVersion: opts.expectedVersion } : {}),
      },
    });
    return { status: res.statusCode, body: res.json<Answer>(), raw: res.body };
  }

  async function upload(by: Person, intake: 'data-file' | 'default' = 'data-file'): Promise<string> {
    const attachmentId = id();
    const key = `${WORKSPACE}/${attachmentId}/synthetic.log`;
    objects.set(key, Buffer.from('synthetic'));
    await sql(
      "insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, sha256, intake_profile) values ($1,'synthetic.log',9,'text/plain',$2,$3,$4,$5)",
      [attachmentId, key, by.id, H('c'), intake],
    );
    attachments.push(attachmentId);
    return attachmentId;
  }

  async function seedProject(ws: string, mId: string, owner: string, swId: string | null = null): Promise<string> {
    const pId = String(defined((await sql("insert into log_lifecycle.development_project (workspace_id,model_id,software_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,$3,'new',$4,$4,$4) returning id", [ws, mId, swId, owner])).rows[0]).id);
    projects.push(pId);
    return pId;
  }

  async function seedRound(ws: string, pId: string, seq: number, owner: string, status: 'open' | 'closed' = 'open', closedAt?: string): Promise<string> {
    const rId = String(defined((await sql(
      `insert into log_lifecycle.validation_round (workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by,closed_by,closed_at)
       values ($1,$2,$3,'registered',$4,$5,$6,$7,$7,$8,$9) returning id`,
      [ws, pId, seq, status, SAMPLE_SET, H('a'), owner, status === 'closed' ? owner : null, status === 'closed' ? (closedAt ?? '2026-01-02T00:00:00Z') : null],
    )).rows[0]).id);
    return rId;
  }

  async function seedIssue(ws: string, pId: string, rId: string, reporter: string): Promise<string> {
    const iId = String(defined((await sql(
      "insert into log_lifecycle.validation_issue (workspace_id,project_id,first_round_id,title,body,reporter_actor_id) values ($1,$2,$3,'Synthetic observation','Synthetic body',$4) returning id",
      [ws, pId, rId, reporter],
    )).rows[0]).id);
    issues.push(iId);
    return iId;
  }

  /** Snapshot of write counts across issue tables, attachment links, core.audit_log, and core.idempotency_keys. */
  async function writeCounts(actorId: string) {
    const { rows } = await sql(`select
      (select count(*)::int from log_lifecycle.validation_issue where workspace_id=$1) as issues,
      (select count(*)::int from log_lifecycle.validation_issue_occurrence where workspace_id=$1) as occurrences,
      (select count(*)::int from log_lifecycle.validation_issue_evidence_ref where workspace_id=$1) as evidence,
      (select count(*)::int from log_lifecycle.validation_issue_comment where workspace_id=$1) as issue_comments,
      (select count(*)::int from log_lifecycle.round_comment where workspace_id=$1) as round_comments,
      (select count(*)::int from log_lifecycle.validation_issue_event where workspace_id=$1) as events,
      (select count(*)::int from log_lifecycle.validation_issue_attachment_event where workspace_id=$1) as att_events,
      (select count(*)::int from log_lifecycle.validation_issue_transition where workspace_id=$1) as transitions,
      (select count(*)::int from voc.voc_attachments where parent_kind='validation_issue') as linked_atts,
      (select count(*)::int from core.audit_log where actor_id=$2) as audits,
      (select count(*)::int from core.idempotency_keys where actor_id=$2) as receipts`, [WORKSPACE, actorId]);
    return rows[0];
  }

  function expectNotFoundEnvelope(reply: { status: number; body: Answer; raw: string }) {
    expect(reply.status, reply.raw).toBe(200);
    expect(reply.body, reply.raw).toEqual({
      outcome: 'not_found',
      data: null,
      version: null,
      fieldErrors: [],
      replayed: false,
      correlationId: expect.any(String),
    });
  }

  beforeEach(async () => {
    await sql('delete from core.rate_limits');
  });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: db, storage });
    await app.ready();

    admin = await person('admin');
    actor = await person('developer');
    plainUser = await person('user');
    await grant(actor, 'lifecycle.issue.contribute');
    await grant(actor, 'lifecycle.issue.link');
    await grant(actor, 'lifecycle.issue.triage');

    vendorId = String(defined((await sql('insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$2,$2,$3,$3) returning id', [WORKSPACE, tag, actor.id])).rows[0]).id);
    vendors.push(vendorId);
    modelId = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [WORKSPACE, vendorId, `${tag}-vis`, actor.id])).rows[0]).id);
    hiddenModelId = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'restricted',$4,$4) returning id", [WORKSPACE, vendorId, `${tag}-hid`, actor.id])).rows[0]).id);
    models.push(modelId, hiddenModelId);

    visibleSwId = String(defined((await sql("insert into knowledge.software_version (workspace_id,model_id,version_label,version_key,name,access_mode,created_by,updated_by) values ($1,$2,'1.0','1.0','1.0','internal',$3,$3) returning id", [WORKSPACE, modelId, actor.id])).rows[0]).id);
    restrictedSwId = String(defined((await sql("insert into knowledge.software_version (workspace_id,model_id,version_label,version_key,name,access_mode,created_by,updated_by) values ($1,$2,'2.0','2.0','2.0','restricted',$3,$3) returning id", [WORKSPACE, modelId, actor.id])).rows[0]).id);
    softwares.push(visibleSwId, restrictedSwId);

    projectId = await seedProject(WORKSPACE, modelId, actor.id, visibleSwId);
    roundId = await seedRound(WORKSPACE, projectId, 1, actor.id, 'closed', '2026-01-01T00:00:00Z');
    await seedRound(WORKSPACE, projectId, 2, actor.id, 'closed', '2026-01-02T00:00:00Z');

    // A hidden Round on the visible project (created with restricted SW pinned on Round)
    await sql('update log_lifecycle.development_project set software_id=$2,row_version=row_version+1 where id=$1', [projectId, restrictedSwId]);
    hiddenRoundOnVisibleProjectId = await seedRound(WORKSPACE, projectId, 3, actor.id, 'closed', '2026-01-03T00:00:00Z');
    await sql('update log_lifecycle.development_project set software_id=$2,row_version=row_version+1 where id=$1', [projectId, visibleSwId]);

    const otherModelId = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [WORKSPACE, vendorId, `${tag}-oth`, actor.id])).rows[0]).id);
    const hiddenSwModelId = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [WORKSPACE, vendorId, `${tag}-hsw`, actor.id])).rows[0]).id);
    models.push(otherModelId, hiddenSwModelId);
    const hiddenSwModelVisSw = String(defined((await sql("insert into knowledge.software_version (workspace_id,model_id,version_label,version_key,name,access_mode,created_by,updated_by) values ($1,$2,'1.0','1.0','1.0','internal',$3,$3) returning id", [WORKSPACE, hiddenSwModelId, actor.id])).rows[0]).id);
    const hiddenSwModelRestrSw = String(defined((await sql("insert into knowledge.software_version (workspace_id,model_id,version_label,version_key,name,access_mode,created_by,updated_by) values ($1,$2,'2.0','2.0','2.0','restricted',$3,$3) returning id", [WORKSPACE, hiddenSwModelId, actor.id])).rows[0]).id);
    softwares.push(hiddenSwModelVisSw, hiddenSwModelRestrSw);

    otherProjectId = await seedProject(WORKSPACE, otherModelId, actor.id);
    otherRoundId = await seedRound(WORKSPACE, otherProjectId, 1, actor.id, 'open');

    // A visible Round whose project's current software is restricted
    hiddenProjectBySwId = await seedProject(WORKSPACE, hiddenSwModelId, actor.id, hiddenSwModelVisSw);
    visibleRoundOnHiddenSwProjectId = await seedRound(WORKSPACE, hiddenProjectBySwId, 1, actor.id, 'open');
    await sql('update log_lifecycle.development_project set software_id=$2,row_version=row_version+1 where id=$1', [hiddenProjectBySwId, hiddenSwModelRestrSw]);

    hiddenModelProjectId = await seedProject(WORKSPACE, hiddenModelId, actor.id);
    hiddenModelRoundId = await seedRound(WORKSPACE, hiddenModelProjectId, 1, actor.id, 'open');

    issueId = await seedIssue(WORKSPACE, projectId, roundId, actor.id);
    await sql('insert into log_lifecycle.validation_issue_occurrence (workspace_id,project_id,issue_id,round_id,linker_actor_id) values ($1,$2,$3,$4,$5)', [WORKSPACE, projectId, issueId, roundId, actor.id]);
    hiddenRoundOccurrenceId = String(defined((await sql('insert into log_lifecycle.validation_issue_occurrence (workspace_id,project_id,issue_id,round_id,linker_actor_id) values ($1,$2,$3,$4,$5) returning id', [WORKSPACE, projectId, issueId, hiddenRoundOnVisibleProjectId, actor.id])).rows[0]).id);
    hiddenIssueId = await seedIssue(WORKSPACE, hiddenModelProjectId, hiddenModelRoundId, actor.id);

    commentId = String(defined((await sql("insert into log_lifecycle.validation_issue_comment (workspace_id,issue_id,author_actor_id,body) values ($1,$2,$3,'Original') returning id", [WORKSPACE, issueId, actor.id])).rows[0]).id);
    eventId = String(defined((await sql("insert into log_lifecycle.validation_issue_event (workspace_id,issue_id,kind,field,body,actor_id) values ($1,$2,'field_corrected','title','Original',$3) returning id", [WORKSPACE, issueId, actor.id])).rows[0]).id);

    requestId = String(defined((await sql('insert into log_lifecycle.execution_request (workspace_id,round_id,priority,request_digest,requested_by_actor_id,idempotency_key) values ($1,$2,1,$3,$4,$5) returning id', [WORKSPACE, roundId, H('a'), actor.id, id()])).rows[0]).id);
    otherRequestId = String(defined((await sql('insert into log_lifecycle.execution_request (workspace_id,round_id,priority,request_digest,requested_by_actor_id,idempotency_key) values ($1,$2,1,$3,$4,$5) returning id', [WORKSPACE, otherRoundId, H('b'), actor.id, id()])).rows[0]).id);
    requests.push(requestId, otherRequestId);
    attemptId = String(defined((await sql('insert into log_lifecycle.execution_attempt (workspace_id,request_id,attempt_no,worker_actor_id,input_manifest_digest) values ($1,$2,1,$3,$4) returning id', [WORKSPACE, requestId, actor.id, H('a')])).rows[0]).id);
    otherAttemptId = String(defined((await sql('insert into log_lifecycle.execution_attempt (workspace_id,request_id,attempt_no,worker_actor_id,input_manifest_digest) values ($1,$2,1,$3,$4) returning id', [WORKSPACE, otherRequestId, actor.id, H('b')])).rows[0]).id);
    ruleResultId = String(defined((await sql("insert into log_lifecycle.rule_result (workspace_id,attempt_id,rule_id,result,required) values ($1,$2,'r1','FAIL',true) returning id", [WORKSPACE, attemptId])).rows[0]).id);
    otherRuleResultId = String(defined((await sql("insert into log_lifecycle.rule_result (workspace_id,attempt_id,rule_id,result,required) values ($1,$2,'r2','FAIL',true) returning id", [WORKSPACE, otherAttemptId])).rows[0]).id);

    // Pre-attach one file on issueId and one on a second visible issue
    const secondIssueId = await seedIssue(WORKSPACE, projectId, roundId, actor.id);
    attachedFileId = await upload(actor);
    otherIssueAttachedFileId = await upload(actor);
    await sql("update voc.voc_attachments set parent_kind='validation_issue', parent_id=$2, linked_at=now() where id=$1", [attachedFileId, issueId]);
    await sql("insert into log_lifecycle.validation_issue_attachment_event (workspace_id,issue_id,attachment_id,action,actor_id) values ($1,$2,$3,'attached',$4)", [WORKSPACE, issueId, attachedFileId, actor.id]);
    await sql("update voc.voc_attachments set parent_kind='validation_issue', parent_id=$2, linked_at=now() where id=$1", [otherIssueAttachedFileId, secondIssueId]);
    await sql("insert into log_lifecycle.validation_issue_attachment_event (workspace_id,issue_id,attachment_id,action,actor_id) values ($1,$2,$3,'attached',$4)", [WORKSPACE, secondIssueId, otherIssueAttachedFileId, actor.id]);

    // Other workspace fixtures
    otherWorkspace = String(defined((await sql('insert into core.workspaces (name) values ($1) returning id', [`${tag}-ws`])).rows[0]).id);
    workspaces.push(otherWorkspace);
    foreignActor = (await insertActorRow(db, { workspaceId: otherWorkspace, externalId: `${tag}-foreign`, roleLevel: 'admin' })).id;
    people.push(foreignActor);
    const fVendor = String(defined((await sql('insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$2,$2,$3,$3) returning id', [otherWorkspace, `${tag}-fv`, foreignActor])).rows[0]).id);
    vendors.push(fVendor);
    const fModel = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [otherWorkspace, fVendor, `${tag}-fm`, foreignActor])).rows[0]).id);
    models.push(fModel);
    foreignProjectId = await seedProject(otherWorkspace, fModel, foreignActor);
    foreignRoundId = await seedRound(otherWorkspace, foreignProjectId, 1, foreignActor, 'open');
    foreignIssueId = await seedIssue(otherWorkspace, foreignProjectId, foreignRoundId, foreignActor);
    foreignOccurrenceId = String(defined((await sql('insert into log_lifecycle.validation_issue_occurrence (workspace_id,project_id,issue_id,round_id,linker_actor_id) values ($1,$2,$3,$4,$5) returning id', [otherWorkspace, foreignProjectId, foreignIssueId, foreignRoundId, foreignActor])).rows[0]).id);
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    const client = await migrate.pool.connect();
    try {
      await client.query('begin');
      for (const table of ISSUE_TABLES) {
        await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
        if (table === 'round_comment') {
          await client.query('delete from log_lifecycle.round_comment where round_id in (select id from log_lifecycle.validation_round where project_id = any($1))', [projects]);
        } else if (table === 'validation_issue_evidence_ref') {
          await client.query('delete from log_lifecycle.validation_issue_evidence_ref where occurrence_id in (select id from log_lifecycle.validation_issue_occurrence where project_id = any($1))', [projects]);
        } else {
          await client.query(`delete from log_lifecycle.${table} where ${table === 'validation_issue' ? 'id' : 'issue_id'} = any($1)`, [issues]);
        }
        await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
      }
      await client.query('delete from voc.voc_attachments where id = any($1)', [attachments]);
      await client.query('delete from log_lifecycle.rule_result where attempt_id in (select id from log_lifecycle.execution_attempt where request_id = any($1))', [requests]);
      await client.query('delete from log_lifecycle.execution_attempt where request_id = any($1)', [requests]);
      await client.query('delete from log_lifecycle.execution_request where id = any($1)', [requests]);
      await client.query('delete from log_lifecycle.validation_round where project_id = any($1)', [projects]);
      await client.query('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await client.query('delete from knowledge.software_version where id = any($1)', [softwares]);
      await client.query('delete from knowledge.equipment_model where id = any($1)', [models]);
      await client.query('delete from knowledge.vendor where id = any($1)', [vendors]);
      for (const [table, column] of [
        ['permission.permission_grants', 'actor_id'],
        ['core.idempotency_keys', 'actor_id'],
        ['core.audit_log', 'actor_id'],
        ['core.sessions', 'actor_id'],
        ['core.actors', 'id'],
      ]) {
        await client.query(`delete from ${table} where ${column} = any($1)`, [people]);
      }
      await client.query('delete from log_lifecycle.validation_issue_counter where workspace_id = any($1)', [workspaces]);
      await client.query('delete from core.workspaces where id = any($1)', [workspaces]);
      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      throw err;
    } finally {
      client.release();
    }
    await app?.close();
    await db?.close();
    await migrate.close();
  });

  const MISS_CASES: readonly MissCase[] = [
    // register
    { label: 'register / hidden firstRoundId (model)', action: 'validationIssueRegister', actor: () => actor, input: () => ({ projectId: hiddenModelProjectId, firstRoundId: hiddenModelRoundId, title: 'T', body: 'B' }) },
    { label: 'register / hidden firstRoundId (round SW)', action: 'validationIssueRegister', actor: () => actor, input: () => ({ projectId, firstRoundId: hiddenRoundOnVisibleProjectId, title: 'T', body: 'B' }) },
    { label: 'register / foreign firstRoundId', action: 'validationIssueRegister', actor: () => actor, input: () => ({ projectId, firstRoundId: foreignRoundId, title: 'T', body: 'B' }) },
    { label: 'register / unknown firstRoundId', action: 'validationIssueRegister', actor: () => actor, input: () => ({ projectId, firstRoundId: id(), title: 'T', body: 'B' }) },
    { label: 'register / projectId not Round project', action: 'validationIssueRegister', actor: () => actor, input: () => ({ projectId: otherProjectId, firstRoundId: roundId, title: 'T', body: 'B' }) },
    { label: 'register / hidden projectId (project SW restricted)', action: 'validationIssueRegister', actor: () => actor, input: () => ({ projectId: hiddenProjectBySwId, firstRoundId: visibleRoundOnHiddenSwProjectId, title: 'T', body: 'B' }) },
    // comment
    { label: 'comment / hidden issueId', action: 'validationIssueComment', actor: () => actor, input: () => ({ issueId: hiddenIssueId, body: 'B' }) },
    { label: 'comment / foreign issueId', action: 'validationIssueComment', actor: () => actor, input: () => ({ issueId: foreignIssueId, body: 'B' }) },
    { label: 'comment / unknown issueId', action: 'validationIssueComment', actor: () => actor, input: () => ({ issueId: id(), body: 'B' }) },
    // correct
    { label: 'correct / hidden issueId', action: 'validationIssueCorrect', actor: () => actor, input: () => ({ issueId: hiddenIssueId, field: 'title', body: 'B' }) },
    { label: 'correct / foreign issueId', action: 'validationIssueCorrect', actor: () => actor, input: () => ({ issueId: foreignIssueId, field: 'title', body: 'B' }) },
    { label: 'correct / unknown issueId', action: 'validationIssueCorrect', actor: () => actor, input: () => ({ issueId: id(), field: 'title', body: 'B' }) },
    // linkOccurrence
    { label: 'linkOccurrence / hidden issueId', action: 'validationIssueLinkOccurrence', actor: () => actor, input: () => ({ issueId: hiddenIssueId, roundId }) },
    { label: 'linkOccurrence / foreign issueId', action: 'validationIssueLinkOccurrence', actor: () => actor, input: () => ({ issueId: foreignIssueId, roundId }) },
    { label: 'linkOccurrence / unknown issueId', action: 'validationIssueLinkOccurrence', actor: () => actor, input: () => ({ issueId: id(), roundId }) },
    { label: 'linkOccurrence / hidden roundId', action: 'validationIssueLinkOccurrence', actor: () => actor, input: () => ({ issueId, roundId: hiddenRoundOnVisibleProjectId }) },
    { label: 'linkOccurrence / foreign roundId', action: 'validationIssueLinkOccurrence', actor: () => actor, input: () => ({ issueId, roundId: foreignRoundId }) },
    { label: 'linkOccurrence / unknown roundId', action: 'validationIssueLinkOccurrence', actor: () => actor, input: () => ({ issueId, roundId: id() }) },
    { label: 'linkOccurrence / roundId of another project (S5)', action: 'validationIssueLinkOccurrence', actor: () => actor, input: () => ({ issueId, roundId: otherRoundId }) },
    // linkEvidence
    { label: 'linkEvidence / hidden occurrenceId (issue hidden)', action: 'validationIssueLinkEvidence', actor: () => actor, input: async () => ({ occurrenceId: String(defined((await sql('insert into log_lifecycle.validation_issue_occurrence (workspace_id,project_id,issue_id,round_id,linker_actor_id) values ($1,$2,$3,$4,$5) returning id', [WORKSPACE, hiddenModelProjectId, hiddenIssueId, hiddenModelRoundId, actor.id])).rows[0]).id), refs: [{ fileRef: 'synthetic.log', line: 1, fileSha256: H('a') }] }) },
    { label: 'linkEvidence / hidden occurrenceId (round SW hidden)', action: 'validationIssueLinkEvidence', actor: () => actor, input: () => ({ occurrenceId: hiddenRoundOccurrenceId, refs: [{ fileRef: 'synthetic.log', line: 1, fileSha256: H('a') }] }) },
    { label: 'linkEvidence / foreign occurrenceId', action: 'validationIssueLinkEvidence', actor: () => actor, input: () => ({ occurrenceId: foreignOccurrenceId, refs: [{ fileRef: 'synthetic.log', line: 1, fileSha256: H('a') }] }) },
    { label: 'linkEvidence / unknown occurrenceId', action: 'validationIssueLinkEvidence', actor: () => actor, input: () => ({ occurrenceId: id(), refs: [{ fileRef: 'synthetic.log', line: 1, fileSha256: H('a') }] }) },
    // roundDiscussionComment
    { label: 'roundDiscussionComment / hidden roundId (model)', action: 'roundDiscussionComment', actor: () => actor, input: () => ({ roundId: hiddenModelRoundId, body: 'B' }) },
    { label: 'roundDiscussionComment / hidden roundId (round SW)', action: 'roundDiscussionComment', actor: () => actor, input: () => ({ roundId: hiddenRoundOnVisibleProjectId, body: 'B' }) },
    { label: 'roundDiscussionComment / foreign roundId', action: 'roundDiscussionComment', actor: () => actor, input: () => ({ roundId: foreignRoundId, body: 'B' }) },
    { label: 'roundDiscussionComment / unknown roundId', action: 'roundDiscussionComment', actor: () => actor, input: () => ({ roundId: id(), body: 'B' }) },
    // attachFiles
    { label: 'attachFiles / hidden issueId', action: 'validationIssueAttachFiles', actor: () => actor, input: async () => ({ issueId: hiddenIssueId, attachmentIds: [await upload(actor)] }) },
    { label: 'attachFiles / foreign issueId', action: 'validationIssueAttachFiles', actor: () => actor, input: async () => ({ issueId: foreignIssueId, attachmentIds: [await upload(actor)] }) },
    { label: 'attachFiles / unknown issueId', action: 'validationIssueAttachFiles', actor: () => actor, input: async () => ({ issueId: id(), attachmentIds: [await upload(actor)] }) },
    // deleteFile
    { label: 'deleteFile / hidden issueId', action: 'validationIssueDeleteFile', actor: () => admin, input: () => ({ issueId: hiddenIssueId, attachmentId: attachedFileId, reason: 'Synthetic reason' }) },
    { label: 'deleteFile / foreign issueId', action: 'validationIssueDeleteFile', actor: () => admin, input: () => ({ issueId: foreignIssueId, attachmentId: attachedFileId, reason: 'Synthetic reason' }) },
    { label: 'deleteFile / unknown issueId', action: 'validationIssueDeleteFile', actor: () => admin, input: () => ({ issueId: id(), attachmentId: attachedFileId, reason: 'Synthetic reason' }) },
    { label: 'deleteFile / unknown attachmentId', action: 'validationIssueDeleteFile', actor: () => admin, input: () => ({ issueId, attachmentId: id(), reason: 'Synthetic reason' }) },
    { label: 'deleteFile / another issue attachmentId', action: 'validationIssueDeleteFile', actor: () => admin, input: () => ({ issueId, attachmentId: otherIssueAttachedFileId, reason: 'Synthetic reason' }) },
    { label: 'deleteFile / unlinked upload attachmentId', action: 'validationIssueDeleteFile', actor: () => admin, input: async () => ({ issueId, attachmentId: await upload(actor), reason: 'Synthetic reason' }) },
    // changeState
    { label: 'changeState / hidden issueId', action: 'validationIssueChangeState', actor: () => actor, expectedVersion: '0', input: () => ({ issueId: hiddenIssueId, toState: 'investigating', assigneeActorId: actor.id }) },
    { label: 'changeState / foreign issueId', action: 'validationIssueChangeState', actor: () => actor, expectedVersion: '0', input: () => ({ issueId: foreignIssueId, toState: 'investigating', assigneeActorId: actor.id }) },
    { label: 'changeState / unknown issueId', action: 'validationIssueChangeState', actor: () => actor, expectedVersion: '0', input: () => ({ issueId: id(), toState: 'investigating', assigneeActorId: actor.id }) },
  ];

  it.each(MISS_CASES)('row 2: $label answers 200 not_found with zero writes/audits/receipts', async testCase => {
    const who = testCase.actor();
    const payload = await testCase.input();
    const before = await writeCounts(who.id);
    const reply = await act(
      testCase.action,
      payload,
      who,
      testCase.expectedVersion === undefined ? {} : { expectedVersion: testCase.expectedVersion },
    );
    expectNotFoundEnvelope(reply);
    expect(await writeCounts(who.id)).toEqual(before);
  });

  it('D1: fresh changeState with unknown or hidden occurrenceId answers 200 invalid occurrenceId: not_found', async () => {
    const target = await seedIssue(WORKSPACE, projectId, roundId, actor.id);
    expect((await act('validationIssueChangeState', { issueId: target, toState: 'investigating', assigneeActorId: actor.id }, actor, { expectedVersion: '0' })).body.outcome).toBe('ok');
    expect((await act('validationIssueChangeState', { issueId: target, toState: 'fix_requested', assigneeActorId: actor.id, reason: 'Defect confirmed' }, actor, { expectedVersion: '1' })).body.outcome).toBe('ok');
    const hiddenLaterRoundOcc = String(defined((await sql('insert into log_lifecycle.validation_issue_occurrence (workspace_id,project_id,issue_id,round_id,linker_actor_id) values ($1,$2,$3,$4,$5) returning id', [WORKSPACE, projectId, target, hiddenRoundOnVisibleProjectId, actor.id])).rows[0]).id);

    const before = await writeCounts(actor.id);
    for (const badOcc of [id(), hiddenLaterRoundOcc]) {
      const reply = await act(
        'validationIssueChangeState',
        { issueId: target, toState: 'fix_verified', assigneeActorId: actor.id, reason: 'Check', occurrenceId: badOcc },
        actor,
        { expectedVersion: '2' },
      );
      expect(reply.status, reply.raw).toBe(200);
      expect(reply.body).toMatchObject({ outcome: 'invalid', data: null, fieldErrors: [{ path: ['occurrenceId'], code: 'not_found' }] });
    }
    expect(await writeCounts(actor.id)).toEqual(before);
  });

  describe('phase-specific hidden target + authority loss (S1, S2, S4, S5)', () => {
    it.each<[string, IssueActionName, () => Record<string, unknown>, string | undefined]>([
      ['register', 'validationIssueRegister', () => ({ projectId: hiddenModelProjectId, firstRoundId: hiddenModelRoundId, title: 'T', body: 'B' }), undefined],
      ['comment', 'validationIssueComment', () => ({ issueId: hiddenIssueId, body: 'B' }), undefined],
      ['correct', 'validationIssueCorrect', () => ({ issueId: hiddenIssueId, field: 'title', body: 'B' }), undefined],
      ['linkOccurrence (issue)', 'validationIssueLinkOccurrence', () => ({ issueId: hiddenIssueId, roundId }), undefined],
      ['linkOccurrence (round)', 'validationIssueLinkOccurrence', () => ({ issueId, roundId: hiddenRoundOnVisibleProjectId }), undefined],
      ['linkEvidence', 'validationIssueLinkEvidence', () => ({ occurrenceId: hiddenRoundOccurrenceId, refs: [{ fileRef: 'synthetic.log', line: 1, fileSha256: H('a') }] }), undefined],
      ['roundDiscussionComment', 'roundDiscussionComment', () => ({ roundId: hiddenModelRoundId, body: 'B' }), undefined],
      ['attachFiles', 'validationIssueAttachFiles', () => ({ issueId: hiddenIssueId, attachmentIds: [id()] }), undefined],
      ['deleteFile', 'validationIssueDeleteFile', () => ({ issueId: hiddenIssueId, attachmentId: attachedFileId, reason: 'Synthetic reason' }), undefined],
      ['changeState', 'validationIssueChangeState', () => ({ issueId: hiddenIssueId, toState: 'investigating', assigneeActorId: actor.id }), '0'],
    ])('S1 (%s): hidden target + missing capability answers 200 not_found', async (_label, action, getInput, expectedVersion) => {
      const before = await writeCounts(plainUser.id);
      const reply = await act(action, getInput(), plainUser, expectedVersion === undefined ? {} : { expectedVersion });
      expectNotFoundEnvelope(reply);
      expect(await writeCounts(plainUser.id)).toEqual(before);
    });

    it('S1 contrast: visible target + S5/S6 miss without capability answers forbidden', async () => {
      // linkOccurrence: visible issue + visible Round of another project -> visibleTarget passes, capability denied at S1
      expect((await act('validationIssueLinkOccurrence', { issueId, roundId: otherRoundId }, plainUser)).body.outcome).toBe('forbidden');
      // deleteFile: visible issue + unknown attachmentId -> visibleTarget passes, console:access denied at S1
      expect((await act('validationIssueDeleteFile', { issueId, attachmentId: id(), reason: 'Synthetic reason' }, actor)).body.outcome).toBe('forbidden');
    });

    it.each([false, true])('S2 (key lock wait, revokeCapability=%s): hidden target answers 200 not_found with zero writes', async alsoRevoke => {
      const targetModel = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [WORKSPACE, vendorId, `${tag}-s2-${String(alsoRevoke)}`, actor.id])).rows[0]).id);
      models.push(targetModel);
      const pId = await seedProject(WORKSPACE, targetModel, actor.id);
      const rId = await seedRound(WORKSPACE, pId, 1, actor.id, 'open');
      const iId = await seedIssue(WORKSPACE, pId, rId, actor.id);
      const key = id();
      const before = await writeCounts(actor.id);

      try {
        const reply = await afterLockWait(
          migrate.pool,
          ['select pg_advisory_xact_lock(hashtext($1), hashtext($2))', [actor.id, key]],
          () => act('validationIssueComment', { issueId: iId, body: 'Wait on S2' }, actor, { key }),
          async () => {
            await sql("update knowledge.equipment_model set access_mode='restricted',row_version=row_version+1 where id=$1", [targetModel]);
            if (alsoRevoke) await revoke(actor, 'lifecycle.issue.contribute');
          },
        );
        expectNotFoundEnvelope(reply);
        expect(await writeCounts(actor.id)).toEqual(before);
      } finally {
        if (alsoRevoke) await grant(actor, 'lifecycle.issue.contribute');
      }
    });

    it('S4 (changeState currentVersion project lock wait): hidden answers not_found even if capability revoked, but missing fresh actor answers forbidden', async () => {
      const mId = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [WORKSPACE, vendorId, `${tag}-s4`, actor.id])).rows[0]).id);
      models.push(mId);
      const pId = await seedProject(WORKSPACE, mId, actor.id);
      const rId = await seedRound(WORKSPACE, pId, 1, actor.id, 'open');
      const iId = await seedIssue(WORKSPACE, pId, rId, actor.id);

      // 1) Hidden + capability revoked while blocked on S4 project lock -> not_found (visibleTarget precedes allowed)
      const triager = await person('developer');
      await grant(triager, 'lifecycle.issue.triage');
      const before1 = await writeCounts(triager.id);
      const r1 = await afterLockWait(
        migrate.pool,
        ['select id from log_lifecycle.development_project where id=$1 for update', [pId]],
        () => act('validationIssueChangeState', { issueId: iId, toState: 'investigating', assigneeActorId: triager.id }, triager, { expectedVersion: '0' }),
        async () => {
          await sql("update knowledge.equipment_model set access_mode='restricted',row_version=row_version+1 where id=$1", [mId]);
          await revoke(triager, 'lifecycle.issue.triage');
        },
      );
      expectNotFoundEnvelope(r1);
      expect(await writeCounts(triager.id)).toEqual(before1);

      // Restore visibility for case 2
      await sql("update knowledge.equipment_model set access_mode='internal',row_version=row_version+1 where id=$1", [mId]);

      // 2) Hidden + fresh actor deleted while blocked on S4 project lock -> forbidden (currentActor checked before authorize)
      const doomed = await person('developer');
      await grant(doomed, 'lifecycle.issue.triage');
      const before2 = await writeCounts(doomed.id);
      const r2 = await afterLockWait(
        migrate.pool,
        ['select id from log_lifecycle.development_project where id=$1 for update', [pId]],
        () => act('validationIssueChangeState', { issueId: iId, toState: 'investigating', assigneeActorId: actor.id }, doomed, { expectedVersion: '0' }),
        async () => {
          await sql("update knowledge.equipment_model set access_mode='restricted',row_version=row_version+1 where id=$1", [mId]);
          await sql('delete from permission.permission_grants where actor_id=$1', [doomed.id]);
          await sql('delete from core.sessions where actor_id=$1', [doomed.id]);
          await sql('delete from core.actors where id=$1', [doomed.id]);
        },
      );
      expect(r2.status, r2.raw).toBe(200);
      expect(r2.body.outcome).toBe('forbidden');
      expect(await writeCounts(doomed.id)).toEqual(before2);

      // 3) Visible + stale expectedVersion while blocked -> conflict with current version
      await sql("update knowledge.equipment_model set access_mode='internal',row_version=row_version+1 where id=$1", [mId]);
      const moved = await act('validationIssueChangeState', { issueId: iId, toState: 'investigating', assigneeActorId: actor.id }, actor, { expectedVersion: '0' });
      expect(moved.body.outcome).toBe('ok');
      const stale = await afterLockWait(
        migrate.pool,
        ['select id from log_lifecycle.development_project where id=$1 for update', [pId]],
        () => act('validationIssueChangeState', { issueId: iId, toState: 'dismissed', reason: 'stale', duplicateOfIssueId: id() }, actor, { expectedVersion: '0' }),
        async () => undefined,
      );
      expect(stale.body).toMatchObject({ outcome: 'conflict', version: '1', data: null });
    });

    it('S5 (handle project lock wait): miss answers not_found; lost capability or authorizeAtCommit refusal beats S5 miss with forbidden', async () => {
      const mId = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [WORKSPACE, vendorId, `${tag}-s5`, actor.id])).rows[0]).id);
      models.push(mId);
      const pId = await seedProject(WORKSPACE, mId, actor.id);
      const rId = await seedRound(WORKSPACE, pId, 1, actor.id, 'open');
      const iId = await seedIssue(WORKSPACE, pId, rId, actor.id);

      // 1) Hidden while blocked on S5 lock, capability intact -> not_found
      const before1 = await writeCounts(actor.id);
      const r1 = await afterLockWait(
        migrate.pool,
        ['select id from log_lifecycle.development_project where id=$1 for update', [pId]],
        () => act('validationIssueComment', { issueId: iId, body: 'Blocked S5 miss' }, actor),
        async () => { await sql("update knowledge.equipment_model set access_mode='restricted',row_version=row_version+1 where id=$1", [mId]); },
      );
      expectNotFoundEnvelope(r1);
      expect(await writeCounts(actor.id)).toEqual(before1);

      // 2) Hidden AND capability revoked while blocked on S5 lock -> forbidden (judgeFinalAuthority wins)
      await sql("update knowledge.equipment_model set access_mode='internal',row_version=row_version+1 where id=$1", [mId]);
      const who = await person('developer');
      await grant(who, 'lifecycle.issue.contribute');
      const before2 = await writeCounts(who.id);
      const r2 = await afterLockWait(
        migrate.pool,
        ['select id from log_lifecycle.development_project where id=$1 for update', [pId]],
        () => act('validationIssueComment', { issueId: iId, body: 'Blocked S5 revoke' }, who),
        async () => {
          await sql("update knowledge.equipment_model set access_mode='restricted',row_version=row_version+1 where id=$1", [mId]);
          await revoke(who, 'lifecycle.issue.contribute');
        },
      );
      expect(r2.status, r2.raw).toBe(200);
      expect(r2.body.outcome).toBe('forbidden');
      expect(await writeCounts(who.id)).toEqual(before2);

      // 3) Non-reporter correctField when issue hidden while blocked on S5 lock -> forbidden (ownCorrection inside authorizeAtCommit wins)
      await sql("update knowledge.equipment_model set access_mode='internal',row_version=row_version+1 where id=$1", [mId]);
      await grant(who, 'lifecycle.issue.contribute');
      const r3 = await afterLockWait(
        migrate.pool,
        ['select id from log_lifecycle.development_project where id=$1 for update', [pId]],
        () => act('validationIssueCorrect', { issueId: iId, field: 'title', body: 'Non-reporter edit' }, who),
        async () => { await sql("update knowledge.equipment_model set access_mode='restricted',row_version=row_version+1 where id=$1", [mId]); },
      );
      expect(r3.status, r3.raw).toBe(200);
      expect(r3.body.outcome).toBe('forbidden');
      expect(await writeCounts(who.id)).toEqual(before2);
    });
  });

  describe('same-key replay and delete vs new key (rows 48-54)', () => {
    it('rejudges saved replay at S1/S2/S3, preserves delete replay and retries a fresh refusal with the same key', async () => {
      const mId = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [WORKSPACE, vendorId, `${tag}-rep`, actor.id])).rows[0]).id);
      models.push(mId);
      const swId = String(defined((await sql("insert into knowledge.software_version (workspace_id,model_id,version_label,version_key,name,access_mode,created_by,updated_by) values ($1,$2,'r1','r1','r1','internal',$3,$3) returning id", [WORKSPACE, mId, actor.id])).rows[0]).id);
      softwares.push(swId);
      const pId = await seedProject(WORKSPACE, mId, actor.id);
      const r1 = await seedRound(WORKSPACE, pId, 1, actor.id, 'closed', '2026-01-01T00:00:00Z');
      const iId = await seedIssue(WORKSPACE, pId, r1, actor.id);

      // 1) Delete file: same key replays ok; new key answers 200 not_found at S6
      const fileToDelete = await upload(actor);
      expect((await act('validationIssueAttachFiles', { issueId: iId, attachmentIds: [fileToDelete] }, actor)).body.outcome).toBe('ok');
      const deleteKey = id();
      const deleted = await act('validationIssueDeleteFile', { issueId: iId, attachmentId: fileToDelete, reason: 'Remove file' }, admin, { key: deleteKey });
      expect(deleted.body.outcome).toBe('ok');
      const afterDelete = await writeCounts(admin.id);
      const replayedDelete = await act('validationIssueDeleteFile', { issueId: iId, attachmentId: fileToDelete, reason: 'Remove file' }, admin, { key: deleteKey });
      expect(replayedDelete.body).toMatchObject({ outcome: 'ok', data: deleted.body.data, replayed: true });
      const newKeyDelete = await act('validationIssueDeleteFile', { issueId: iId, attachmentId: fileToDelete, reason: 'Remove file' }, admin);
      expectNotFoundEnvelope(newKeyDelete);
      expect(await writeCounts(admin.id)).toEqual(afterDelete);

      // 2) changeState D1 replay: visible issue + occurrence on secondary Round that later becomes restricted -> S3 not_found
      expect((await act('validationIssueChangeState', { issueId: iId, toState: 'investigating', assigneeActorId: actor.id }, actor, { expectedVersion: '0' })).body.outcome).toBe('ok');
      expect((await act('validationIssueChangeState', { issueId: iId, toState: 'fix_requested', assigneeActorId: actor.id, reason: 'fix' }, actor, { expectedVersion: '1' })).body.outcome).toBe('ok');
      await sql('update log_lifecycle.development_project set software_id=$2,row_version=row_version+1 where id=$1', [pId, swId]);
      const laterRound = await seedRound(WORKSPACE, pId, 2, actor.id, 'open');
      await sql('update log_lifecycle.development_project set software_id=null,row_version=row_version+1 where id=$1', [pId]);
      const occurrenceInput = { issueId: iId, roundId: laterRound };
      const occurrenceKey = id();
      const linked = await act('validationIssueLinkOccurrence', occurrenceInput, actor, { key: occurrenceKey });
      expect(linked.body).toMatchObject({ outcome: 'ok', data: { added: true } });
      const occId = (linked.body.data as { id: string }).id;
      const stateKey = id();
      const stateInput = { issueId: iId, toState: 'fix_verified', assigneeActorId: actor.id, reason: 'verified', occurrenceId: occId };
      const stateOk = await act('validationIssueChangeState', stateInput, actor, { key: stateKey, expectedVersion: '2' });
      expect(stateOk.body.outcome).toBe('ok');
      const afterWrites = await writeCounts(actor.id);
      expect((await act('validationIssueLinkOccurrence', occurrenceInput, actor, { key: occurrenceKey })).body)
        .toMatchObject({ outcome: 'ok', replayed: true, data: linked.body.data });
      expect((await act('validationIssueChangeState', stateInput, actor, { key: stateKey, expectedVersion: '2' })).body)
        .toMatchObject({ outcome: 'ok', replayed: true, data: stateOk.body.data });
      await sql("update knowledge.software_version set access_mode='restricted',row_version=row_version+1 where id=$1", [swId]);
      expectNotFoundEnvelope(await act('validationIssueLinkOccurrence', occurrenceInput, actor, { key: occurrenceKey }));
      expectNotFoundEnvelope(await act('validationIssueChangeState', stateInput, actor, { key: stateKey, expectedVersion: '2' }));
      await revoke(actor, 'lifecycle.issue.triage');
      try {
        expect((await act('validationIssueChangeState', stateInput, actor, { key: stateKey, expectedVersion: '2' })).body.outcome).toBe('forbidden');
      } finally {
        await grant(actor, 'lifecycle.issue.triage');
      }
      expect(await writeCounts(actor.id)).toEqual(afterWrites);

      const commentKey = id();
      const commentInput = { issueId: iId, body: 'Saved comment waiting on S2' };
      const saved = await act('validationIssueComment', commentInput, actor, { key: commentKey });
      expect(saved.body.outcome).toBe('ok');
      const afterComment = await writeCounts(actor.id);
      const freshKey = id();
      try {
        const concealedReplay = await afterLockWait(
          migrate.pool,
          ['select pg_advisory_xact_lock(hashtext($1), hashtext($2))', [actor.id, commentKey]],
          () => act('validationIssueComment', commentInput, actor, { key: commentKey }),
          async () => {
            await sql("update knowledge.equipment_model set access_mode='restricted',row_version=row_version+1 where id=$1", [mId]);
            await revoke(actor, 'lifecycle.issue.contribute');
          },
        );
        expectNotFoundEnvelope(concealedReplay);
        expectNotFoundEnvelope(await act('validationIssueComment', commentInput, actor, { key: commentKey })); // Also S1.
        expectNotFoundEnvelope(await act('validationIssueComment', commentInput, actor, { key: freshKey }));
        expect(await writeCounts(actor.id)).toEqual(afterComment);
      } finally {
        await grant(actor, 'lifecycle.issue.contribute');
        await sql("update knowledge.equipment_model set access_mode='internal',row_version=row_version+1 where id=$1", [mId]);
      }
      expect((await act('validationIssueComment', commentInput, actor, { key: freshKey })).body)
        .toMatchObject({ outcome: 'ok', replayed: false });
      expect(await writeCounts(actor.id)).toEqual({
        ...afterComment, issue_comments: afterComment.issue_comments + 1, audits: afterComment.audits + 1, receipts: afterComment.receipts + 1,
      });
    });
  });

  describe('unchanged refusals', () => {
    it.each([
      { action: 'validationIssueLinkEvidence', input: () => ({ occurrenceId: id(), refs: [null] }), path: ['refs', '0'] },
      { action: 'validationIssueChangeState', input: () => ({ issueId: id(), toState: 'investigating', occurrenceId: 'not-a-uuid' }), path: ['occurrenceId'], expectedVersion: '0' },
    ] as const)('$action judges malformed declared fields before a missing target', async row => {
      const expectedVersion = 'expectedVersion' in row ? { expectedVersion: row.expectedVersion } : {};
      const input = row.input();
      expect((await act(row.action, input, plainUser, expectedVersion)).body.outcome).toBe('forbidden');
      expect((await act(row.action, input, actor, expectedVersion)).body)
        .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: row.path, code: 'malformed' }] });
    });

    it('preserves upload invalid, attemptId invalid_location, non-owner forbidden, invalid correction provenance, and idempotency reuse', async () => {
      const before = await writeCounts(actor.id);

      // Invalid upload (default intake instead of data-file)
      const defaultUpload = await upload(actor, 'default');
      expect((await act('validationIssueAttachFiles', { issueId, attachmentIds: [defaultUpload] }, actor)).body)
        .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds', '0'], code: 'invalid' }] });
      expect(await writeCounts(actor.id)).toEqual(before);

      // attemptId / ruleResultId not of that Round
      expect((await act('validationIssueLinkOccurrence', { issueId, roundId, attemptId: otherAttemptId }, actor)).body)
        .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attemptId'], code: 'invalid_location' }] });
      expect((await act('validationIssueLinkOccurrence', { issueId, roundId, attemptId, ruleResultId: otherRuleResultId }, actor)).body)
        .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attemptId'], code: 'invalid_location' }] });
      expect((await act('validationIssueLinkOccurrence', { issueId, roundId, attemptId, ruleResultId }, actor)).body.outcome).toBe('ok');

      // Correcting own vs another person's text, and invalid provenance
      const peer = await person('developer');
      await grant(peer, 'lifecycle.issue.contribute');
      expect((await act('validationIssueCorrect', { issueId, field: 'title', body: 'Peer' }, peer)).body.outcome).toBe('forbidden');
      expect((await act('validationIssueComment', { issueId, body: 'Peer', correctsCommentId: commentId }, peer)).body.outcome).toBe('forbidden');
      expect((await act('validationIssueComment', { issueId, body: 'Bad', correctsCommentId: id() }, actor)).body)
        .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['correctsCommentId'], code: 'not_found' }] });
      expect((await act('validationIssueCorrect', { issueId, field: 'body', body: 'Bad', correctsEventId: eventId }, actor)).body)
        .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['correctsEventId'], code: 'not_found' }] });

      // Same key, other body -> idempotency_key_reuse
      const reuseKey = id();
      expect((await act('validationIssueComment', { issueId, body: 'First' }, actor, { key: reuseKey })).body.outcome).toBe('ok');
      expect((await act('validationIssueComment', { issueId, body: 'Second' }, actor, { key: reuseKey })).body)
        .toMatchObject({ outcome: 'error', message: 'idempotency_key_reuse', fieldErrors: [{ path: ['idempotencyKey'], code: 'idempotency_key_reuse' }] });

      // Ensure counts only grew by the 2 intentional ok calls (linkOccurrence + First comment)
      const after = await writeCounts(actor.id);
      expect(after.occurrences).toBe(before.occurrences + 1);
      expect(after.issue_comments).toBe(before.issue_comments + 1);
      expect(after.transitions).toBe(before.transitions);
      expect(after.events).toBe(before.events);
    });
  });
});
