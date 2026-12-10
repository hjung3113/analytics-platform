import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../db/client.js';
import { defined } from '../../../test-support/defined.js';
import { createAttachmentsService } from '../../attachments/service.js';
import * as readers from '../attachment-parent.js';
import { lifecycleEndpoints } from '../lifecycle-endpoints.js';

const { holdsPlatformPermission, record } = vi.hoisted(() => ({
  holdsPlatformPermission: vi.fn(), record: vi.fn(),
}));
vi.mock('../../platform-port/permissions.js', async (original) => ({
  ...await original<typeof import('../../platform-port/permissions.js')>(), holdsPlatformPermission,
}));
vi.mock('../../core/audit/audit-service.js', () => ({ createAuditService: () => ({ record }) }));

const actor = { actor_id: 'reader', workspace_id: 'workspace', role_level: 'user' } as const;
const row = {
  id: 'file', parent_kind: 'development_project', parent_id: 'project', voc_id: null, comment_id: null,
  comment_kind: null, uploaded_by_actor_id: 'writer', storage_key: 'workspace/file/spec.txt', name: 'spec.txt',
  mime_type: 'text/plain', size_bytes: 4,
};

function fixture({ visible = true, allowed = true, registered = true, foreign = false, failAudit = false } = {}) {
  holdsPlatformPermission.mockReset().mockResolvedValue(allowed);
  record.mockReset();
  if (failAudit) record.mockRejectedValue(new Error('audit failed'));
  const db = {
    execute: vi.fn()
      .mockResolvedValueOnce({ rows: [{ ...row, storage_key: foreign ? 'foreign/file/spec.txt' : row.storage_key }] })
      .mockResolvedValue({ rows: [{ visible }] }),
    transaction: vi.fn(async (run: (tx: unknown) => Promise<void>) => run({})),
  };
  const deps = { db: db as never, checkService: {} as never };
  const get = vi.fn(async () => ({ stream: Readable.from(['spec']), mimeType: 'text/plain', size: 4 }));
  const service = createAttachmentsService({
    ...deps, storage: { put: vi.fn(), get, delete: vi.fn(), exists: vi.fn() }, auditService: {} as never,
    idempotencyService: {} as never, vocReadService: {} as never,
    parents: registered ? [readers.projectAttachmentParent(deps)] : [],
  });
  return { read: () => service.downloadAttachment({ actor, id: row.id }), get, db };
}

describe('project material byte reads', () => {
  it('admits a project viewer and records one body-free audit before each download', async () => {
    const { read, get, db } = fixture();
    for (let i = 0; i < 2; i++) {
      if (i) db.execute.mockResolvedValueOnce({ rows: [row] });
      await expect(read()).resolves.toMatchObject({ filename: row.name });
    }
    expect(holdsPlatformPermission).toHaveBeenCalledWith(expect.anything(), actor, 'platform:view');
    const query = new PgDialect().sqlToQuery(db.execute.mock.calls[1]?.[0]);
    expect(query.sql).toContain('acl_p.workspace_id');
    expect(query.params).toContain(actor.workspace_id);
    expect(record).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledTimes(2);
    for (const [i, call] of record.mock.calls.entries()) {
      expect(call[1]).toMatchObject({ event_type: 'attachment_read', detail: {
        attachment_id: row.id, parent_kind: row.parent_kind, parent_id: row.parent_id, via: 'download',
      } });
      expect(JSON.stringify(call[1])).not.toContain(row.name);
      expect(record.mock.invocationCallOrder[i]).toBeLessThan(defined(get.mock.invocationCallOrder[i]));
    }
  });

  it.each([
    ['other workspace', { foreign: true }, 'not_found.record'],
    ['unregistered parent', { registered: false }, 'permission.denied'],
    ['hidden or missing project', { visible: false }, 'permission.denied'],
    ['missing platform permission', { allowed: false }, 'permission.denied'],
  ] as const)('refuses %s without audit or storage access', async (_case, options, code) => {
    const { read, get } = fixture(options);
    await expect(read()).rejects.toMatchObject({ code });
    expect(record).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('fails closed when the audit fails', async () => {
    const { read, get } = fixture({ failAudit: true });
    await expect(read()).rejects.toThrow('audit failed');
    expect(get).not.toHaveBeenCalled();
  });
});

it('lists only rows from the snapshot that admitted the viewer', async () => {
  const newMaterial = { ...row, linked_at: '2026-12-10T00:00:00Z' };
  type Snapshot = { visible: boolean; rows: readonly (typeof newMaterial)[] };
  let live: Snapshot = { visible: true, rows: [] };
  const dialect = new PgDialect();
  const execute = (snapshot?: Snapshot) => async (statement: SQL) => {
    const sql = dialect.sqlToQuery(statement).sql;
    const state = snapshot ?? live;
    if (sql.includes('as visible')) {
      // Simulate the commit that revokes visibility and adds a material after the first statement.
      live = { visible: false, rows: [newMaterial] };
      return { rows: [{ visible: state.visible }] };
    }
    if (sql.includes('from voc.voc_attachments')) return { rows: state.rows };
    throw new Error(`unexpected query: ${sql}`);
  };
  const db = {
    execute: execute(),
    transaction: async (
      run: (tx: { execute: ReturnType<typeof execute> }) => Promise<unknown>,
      config?: Parameters<Db['transaction']>[1],
    ) => run({ execute: execute(config?.isolationLevel === 'repeatable read' ? live : undefined) }),
  };
  const endpoint = defined(lifecycleEndpoints({ db } as never).find(item => item.spec.id === 'logLifecycle.projectMaterials'));
  const request = {
    actor, scopes: [], context: {}, params: { projectId: randomUUID() },
    sessionVersion: async () => '', correlationId: 'project-material-list',
  };
  expect(await endpoint.handle(request)).toMatchObject({ outcome: 'ok', data: { rows: [] } });
  expect(await endpoint.handle(request)).toMatchObject({ outcome: 'ok', data: null });
});
