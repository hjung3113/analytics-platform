import { getTableColumns } from 'drizzle-orm';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { createDb } from '../db/client.js';
import { equipmentModels, softwareVersions, vendors } from '../db/schema/knowledge.js';
import { developmentProjects, validationRounds } from '../db/schema/log-lifecycle.js';
import { buildLogKnowledgeContribution } from '../modules/log-knowledge/catalog-endpoints.js';
import { knowledgeLookup } from '../modules/log-knowledge/knowledge-lookup.js';
import { lifecycleEndpoints } from '../modules/log-lifecycle/lifecycle-endpoints.js';
import type { EndpointHandlerArgs } from '../modules/menu-dispatch/types.js';
import { createCheckService, type Decision } from '../modules/permissions/check-service.js';
import { defined } from '../test-support/defined.js';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const actorId = '22222222-2222-4222-8222-222222222222';
const roundId = '33333333-3333-4333-8333-333333333333';
const projectId = '44444444-4444-4444-8444-444444444444';
const modelId = '55555555-5555-4555-8555-555555555555';
const vendorId = '66666666-6666-4666-8666-666666666666';
const processId = '77777777-7777-4777-8777-777777777777';
const attachmentId = '88888888-8888-4888-8888-888888888888';
const softwareId = '99999999-9999-4999-8999-999999999999';
const at = '2026-01-01T00:00:00.000Z';
const model = {
  id: modelId, workspaceId, vendorId, code: 'M1', codeKey: 'm1', name: 'Model 1',
  active: true, rowVersion: 1, accessMode: 'internal', createdAt: at, updatedAt: at,
} satisfies Partial<Record<keyof typeof equipmentModels.$inferSelect, unknown>>;
const round = {
  id: roundId, workspaceId, projectId, ownerModelId: modelId, seq: 1, stage: 'alpha',
  status: 'open', sampleSet: { files: [], sourceOwner: '' }, rowVersion: 1, createdBy: actorId, createdAt: at,
} satisfies Partial<Record<keyof typeof validationRounds.$inferSelect, unknown>>;
const attachment = { id: attachmentId, name: 'sample.txt', sizeBytes: 12, mimeType: 'text/plain', uploadedByActorId: actorId, linkedAt: at };
const link = { source_id: attachmentId, source_type: 'manual_validation_attachment', relation_type: 'evidence_of', created_by: actorId, created_at: at };
const vendor = { id: vendorId, code: 'V1', name: 'Vendor 1', active: true };
const software = { id: softwareId, modelId, versionLabel: '1.2', name: 'Release 1.2', active: true, updatedAt: at };

function columnValues(columns: Record<string, unknown>, row: Record<string, unknown>) {
  return Object.keys(columns).map((key) => row[key] ?? null);
}

function sampleQuery(sql: string) {
  if (sql.startsWith('begin') || sql === 'commit' || sql === 'rollback') return { stage: sql, rows: [] };
  if (sql.includes('from voc.voc_attachments a')) {
    return { stage: 'files', rows: [{
      id: attachmentId, name: attachment.name, size_bytes: '12', mime_type: attachment.mimeType,
      uploaded_by_actor_id: actorId, linked_at: at, sha256: 'sample digest', archived: false,
    }] };
  }
  if (sql.includes('from core.entity_links_app')) return { stage: 'links', rows: [link] };
  const projection = sql.split(' from ', 1)[0];
  if (sql.includes('from "knowledge"."model_process"')) {
    return projection?.includes('"process_category"."code"')
      ? { stage: 'profile processes', rows: [[processId, 'P1', 'Process 1']] }
      : { stage: 'processes', rows: [[modelId, processId, 'Process 1']] };
  }
  if (sql.includes('from "knowledge"."equipment_model"')) {
    if (sql.startsWith('select count(')) return { stage: 'total', rows: [[1]] };
    const columns = columnValues(getTableColumns(equipmentModels), model);
    if (projection?.includes('"vendor"."name"') && !projection.includes('"workspace_id"')) {
      return { stage: 'picker', rows: [[modelId, model.code, model.name, model.active, vendor.name]] };
    }
    if (projection?.includes('"vendor"."code"')) {
      return { stage: 'profile model', rows: [[...columns, ...columnValues(getTableColumns(vendors), vendor)]] };
    }
    const row = sql.includes('left join "log_lifecycle"."development_project"')
      ? [...columns, 'none', 0, null, 'Vendor 1', ...columnValues(getTableColumns(developmentProjects), {}), null, null, null]
      : [...columns, 'Vendor 1', 2, '1.2', 3];
    return { stage: 'models', rows: [row] };
  }
  if (sql.includes('from "knowledge"."software_version"')) {
    if (sql.startsWith('select count(')) return { stage: 'software total', rows: [[1]] };
    const row = columnValues(getTableColumns(softwareVersions), { ...software, rowVersion: 2, releaseOrder: 3, createdAt: at });
    return sql.includes('::int from "knowledge"."knowledge_item"')
      ? { stage: 'profile software', rows: [[...row, 4]] }
      : { stage: 'software page', rows: [row] };
  }
  if (sql.includes('from "knowledge"."knowledge_item"')) return { stage: 'model item count', rows: [[3]] };
  if (sql.includes('from "log_lifecycle"."validation_round"')) {
    if (sql.startsWith('select "id" ')) return { stage: 'round visibility', rows: [[roundId]] };
    if (sql.startsWith('select (select newest.id')) return { stage: 'latest round', rows: [[roundId]] };
    return { stage: 'round', rows: [columnValues(getTableColumns(validationRounds), round)] };
  }
  if (sql.includes('from "log_lifecycle"."development_project"')) return { stage: 'gate project', rows: [[modelId, null, 'alpha', '1', modelId, null]] };
  if (sql.includes('from "log_lifecycle"."execution_request"')) return { stage: 'latest request', rows: [[actorId, 'sample request']] };
  if (sql.includes('from "core"."actors"')) return { stage: 'actor', rows: [['internal_member']] };
  if (sql.includes('from "log_lifecycle"."round_evidence_ref"')) return { stage: 'round refs', rows: [] };
  if (sql.includes('from "log_lifecycle"."gate_decision"')) return { stage: 'gate history', rows: [] };
  if (sql.includes('from "log_lifecycle"."execution_attempt"')) return { stage: 'attempts', rows: [] };
  throw new Error(`Unexpected read: ${sql}`);
}

function fixture() {
  const { db, pool, close } = createDb('');
  const pooledReads: string[] = [];
  const transactionReads: string[] = [];
  const serve = (trace: string[]) => async ({ text }: { text: string }) => {
    const { stage, rows } = sampleQuery(text.toLowerCase());
    trace.push(stage);
    return { rows };
  };
  vi.spyOn(pool, 'query').mockImplementation(serve(pooledReads) as unknown as typeof pool.query);
  vi.spyOn(pool, 'connect').mockImplementation(async () => ({
    query: serve(transactionReads), release: vi.fn(),
  }) as unknown as pg.PoolClient);
  const transaction = vi.spyOn(db, 'transaction');
  const checkService = {
    ...createCheckService({ db }),
    checkCapability: async (): Promise<Decision> => ({ allow: true, via: 'role' }),
  };
  const args: EndpointHandlerArgs = {
    actor: { actor_id: actorId, workspace_id: workspaceId, role_level: 'developer' },
    scopes: [], context: {}, params: {}, sessionVersion: async () => '', correlationId: 'read-snapshot',
  };
  const lifecycle = lifecycleEndpoints({
    db, checkService, knowledgeLookup,
    entityLinks: { createNoManagedSystemLink: vi.fn() },
    ruleCoverage: { findRuleSetRevision: vi.fn() },
  });
  const knowledge = buildLogKnowledgeContribution({ db, checkService });
  return {
    db,
    close,
    async read(id: string, params: Record<string, unknown>) {
      const endpoint = defined([...lifecycle, ...knowledge.endpoints].find((entry) => entry.spec.id === id));
      return endpoint.handle({ ...args, params });
    },
    expectReadOrder(stages: string[]) {
      expect([...pooledReads, ...transactionReads].filter(stage => !stage.startsWith('begin') && stage !== 'commit')).toEqual(stages);
    },
    expectSnapshot(stages: string[]) {
      expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
        isolationLevel: 'repeatable read', accessMode: 'read only',
      });
      expect(pooledReads).toEqual([]);
      expect(transactionReads[0]).toBe('begin isolation level repeatable read read only');
      expect(transactionReads.at(-1)).toBe('commit');
      expect(transactionReads.slice(1, -1).sort()).toEqual([...stages].sort());
    },
  };
}

describe('read snapshots', () => {
  it.each(['pool', 'caller transaction'] as const)('reads the picker page and total together from %s', async (source) => {
    const { db, close, expectReadOrder, expectSnapshot } = fixture();
    const read = (tx: Parameters<typeof knowledgeLookup.listModels>[0]) =>
      knowledgeLookup.listModels(tx, workspaceId, { q: 'M', page: 0, pageSize: 10, modelId }, actorId);
    try {
      const result = source === 'pool' ? await read(db) : await db.transaction(read, {
        isolationLevel: 'repeatable read', accessMode: 'read only',
      });
      expect(result).toStrictEqual({ total: 1, rows: [{ id: modelId, code: model.code, name: model.name, active: true, vendorName: vendor.name }] });
      expectReadOrder(['picker', 'total']);
      expectSnapshot(['picker', 'total']);
    } finally {
      await close();
    }
  });

  it('reads the Model Profile projections together', async () => {
    const { read, close, expectReadOrder, expectSnapshot } = fixture();
    try {
      expect(await read('logKnowledge.modelProfile', { modelId })).toStrictEqual({ outcome: 'ok', data: {
        model: {
          id: modelId, code: model.code, name: model.name, active: true, vendor,
          processes: [{ id: processId, code: 'P1', name: 'Process 1' }], createdAt: at, updatedAt: at,
        },
        softwareVersions: [{ id: softwareId, versionLabel: '1.2', name: 'Release 1.2', active: true, updatedAt: at, itemCount: 4 }],
        truncated: false, modelItems: { total: 3 },
      } });
      const stages = ['profile model', 'profile processes', 'profile software', 'model item count'];
      expectReadOrder(stages);
      expectSnapshot(stages);
    } finally {
      await close();
    }
  });

  it('reads the Software Versions page and total together', async () => {
    const { read, close, expectReadOrder, expectSnapshot } = fixture();
    try {
      expect(await read('logKnowledge.softwareVersions', { page: 0, pageSize: 10 })).toStrictEqual({ outcome: 'ok', data: {
        rows: [{ ...software, code: software.versionLabel, version: '2', releaseOrder: 3, createdAt: at }],
        total: 1,
      } });
      expectReadOrder(['software page', 'software total']);
      expectSnapshot(['software page', 'software total']);
    } finally {
      await close();
    }
  });

  it.each([
    ['logLifecycle.models', { pendingRequests: 0, project: null }],
    ['logKnowledge.models', { softwareCount: 2, latestSoftwareLabel: '1.2' }],
    ['logKnowledge.exploreModels', { softwareCount: 2, latestSoftwareLabel: '1.2', modelItemCount: 3 }],
  ] as const)('%s reads the page, total and processes together', async (id, extra) => {
    const { read, close, expectSnapshot } = fixture();
    try {
      expect(await read(id, {})).toMatchObject({ outcome: 'ok', data: {
        total: 1, rows: [{ id: modelId, name: 'Model 1', processes: [{ id: processId, name: 'Process 1' }], ...extra }],
      } });
      expectSnapshot(['models', 'total', 'processes']);
    } finally {
      await close();
    }
  });

  it('reads Round admission and attachment metadata together', async () => {
    const { read, close, expectSnapshot } = fixture();
    try {
      expect(await read('logLifecycle.roundEvidence', { roundId })).toStrictEqual({
        outcome: 'ok', data: { rows: [attachment] },
      });
      expectSnapshot(['round visibility', 'files']);
    } finally {
      await close();
    }
  });

  it('reads the Gate basis and manual evidence on the Round detail transaction', async () => {
    const { read, close, expectSnapshot } = fixture();
    try {
      expect(await read('logLifecycle.roundDetail', { roundId })).toMatchObject({ outcome: 'ok', data: {
        id: roundId, gateDecisions: [], gateAvailability: { basis: {
          requestDigest: 'sample request', evidenceLinks: [{ attachmentId, linkedAt: at }],
        } },
      } });
      expectSnapshot(['round', 'round refs', 'gate history', 'gate project', 'latest round', 'actor',
        'attempts', 'latest request', 'round visibility', 'links', 'files']);
    } finally {
      await close();
    }
  });
});
