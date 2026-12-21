import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../db/client.js';
import { permissionRequests } from '../../../db/schema/permission.js';
import type { CheckService } from '../check-service.js';
import { createSelectedReadService } from '../selected-read-service.js';
import {
  type PermissionSourceSummaryProvider,
  createSourceSummaryProviderRegistry,
} from '../source-summary-provider.js';

function stubRequestRow(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: randomUUID(),
    batchId: null,
    permissionGroupId: null,
    workspaceId: randomUUID(),
    requesterActorId: randomUUID(),
    requestedScopeKind: 'managed_system',
    requestedScopeSite: null,
    requestedScopeRoom: null,
    requestedCapability: 'voc.read',
    requestedManagedSystemId: randomUUID(),
    requestedObjectType: null,
    requestedObjectId: null,
    reason: 'synthetic read',
    requestedExpiration: null,
    sourceObjectType: 'voc',
    sourceObjectId: randomUUID(),
    sourceActionId: null,
    returnRouteIntent: null,
    status: 'pending',
    revision: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function stubDb(row: ReturnType<typeof stubRequestRow>) {
  const tx = {
    select: () => ({
      from: (table: unknown) => {
        const rows = table === permissionRequests ? [row] : [];
        type Row = typeof row;
        type StubQuery = Promise<Row[]> & {
          where: () => StubQuery;
          orderBy: () => StubQuery;
          limit: () => Promise<Row[]>;
        };
        const makeQuery = (): StubQuery =>
          Object.assign(Promise.resolve(rows), {
            where: makeQuery,
            orderBy: makeQuery,
            limit: async () => rows,
          });
        return makeQuery();
      },
    }),
    execute: async () => ({ rows: [] }),
  };
  const db = {
    transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  } as unknown as Db;
  return { db, tx };
}

const stubCheckService = {} as CheckService;

describe('permission source summary provider registry', () => {
  it('registers and looks up synthetic providers and returns undefined for unregistered kinds', () => {
    const provider: PermissionSourceSummaryProvider = {
      sourceType: 'synthetic',
      readSummary: async () => null,
    };
    const registry = createSourceSummaryProviderRegistry([provider]);

    expect(registry.get('synthetic')).toBe(provider);
    expect(registry.get('unregistered')).toBeUndefined();
  });

  it('rejects duplicate provider registrations', () => {
    const first: PermissionSourceSummaryProvider = {
      sourceType: 'synthetic',
      readSummary: async () => null,
    };
    const second: PermissionSourceSummaryProvider = {
      sourceType: 'synthetic',
      readSummary: async () => null,
    };

    expect(() => createSourceSummaryProviderRegistry([first, second])).toThrow(
      /Duplicate permission source summary provider: synthetic/,
    );
  });

  it('leaves source_summary null when an explicit empty registry is supplied', async () => {
    const row = stubRequestRow();
    const { db } = stubDb(row);
    const service = createSelectedReadService({
      db,
      checkService: stubCheckService,
      sourceSummaryProviders: createSourceSummaryProviderRegistry([]),
    });

    const detail = await service.ownerDetail(
      { actor_id: row.requesterActorId, workspace_id: row.workspaceId, role_level: 'user' },
      row.id,
    );

    expect(detail.source_summary).toBeNull();
  });

  it('invokes the registered provider, skips lookup for null id or unregistered type, and rethrows faults', async () => {
    const sourceId = randomUUID();
    const summary = { type: 'voc', id: sourceId, display_id: 'VOC-1', status: 'received' };
    const readSummary = vi.fn(async () => summary);
    const registry = createSourceSummaryProviderRegistry([{ sourceType: 'voc', readSummary }]);

    const row = stubRequestRow({ sourceObjectType: 'voc', sourceObjectId: sourceId });
    const { db, tx } = stubDb(row);
    const actor = {
      actor_id: row.requesterActorId,
      workspace_id: row.workspaceId,
      role_level: 'user' as const,
    };
    const service = createSelectedReadService({
      db,
      checkService: stubCheckService,
      sourceSummaryProviders: registry,
    });

    const ok = await service.ownerDetail(actor, row.id);
    expect(ok.source_summary).toEqual(summary);
    expect(readSummary).toHaveBeenCalledWith(
      { tx, checkService: stubCheckService, actor },
      sourceId,
    );

    readSummary.mockClear();
    const nullIdRow = stubRequestRow({
      workspaceId: row.workspaceId,
      requesterActorId: row.requesterActorId,
      sourceObjectType: 'voc',
      sourceObjectId: null,
    });
    const nullIdService = createSelectedReadService({
      db: stubDb(nullIdRow).db,
      checkService: stubCheckService,
      sourceSummaryProviders: registry,
    });
    expect((await nullIdService.ownerDetail(actor, nullIdRow.id)).source_summary).toBeNull();
    expect(readSummary).not.toHaveBeenCalled();

    const unregisteredDb = stubDb(
      stubRequestRow({
        workspaceId: row.workspaceId,
        requesterActorId: row.requesterActorId,
        sourceObjectType: 'synthetic',
        sourceObjectId: sourceId,
      }),
    );
    const unregisteredService = createSelectedReadService({
      db: unregisteredDb.db,
      checkService: stubCheckService,
      sourceSummaryProviders: registry,
    });
    expect((await unregisteredService.ownerDetail(actor, row.id)).source_summary).toBeNull();
    expect(readSummary).not.toHaveBeenCalled();

    const fault = new Error('provider fault');
    readSummary.mockRejectedValueOnce(fault);
    await expect(service.ownerDetail(actor, row.id)).rejects.toBe(fault);
  });
});
